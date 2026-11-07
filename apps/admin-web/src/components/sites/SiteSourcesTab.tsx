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
  HttpFaqService,
  type CoreFaqCategory,
} from "../../services/faqService.ts";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  HttpApiDefinitionService,
  type CoreApiDefinition,
} from "../../services/apiDefinitionService.ts";
import {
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
  categoryId: string | null;
  apiDefinitionId: string | null;
};

const faqCategoryKinds = new Set<SiteSource["kind"]>(["faq_category"]);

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
  const faqClient = useMemo(
    () => new HttpFaqService(coreBaseUrl(connection), coreHeaders(connection)),
    [connection],
  );
  const apiClient = useMemo(
    () =>
      new HttpApiDefinitionService(
        coreBaseUrl(connection),
        coreHeaders(connection),
      ),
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
  const [faqCategories, setFaqCategories] = useState<CoreFaqCategory[]>([]);
  const [apiDefinitions, setApiDefinitions] = useState<CoreApiDefinition[]>([]);
  const seq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const [saved, preview, spaceList, categoryList, definitionList] =
        await Promise.all([
          client.sources(site.value.siteId),
          client.resolution(site.value.siteId),
          client.spaces(projectId),
          faqClient
            .listFaqCategories(projectId, { includeArchived: true })
            .catch(() => []),
          apiClient
            .listApiDefinitions(projectId, { lifecycle: "all", limit: 100 })
            .then((page) => page.items)
            .catch(() => []),
        ]);
      const needed = new Set(
        saved.value.sources.flatMap((s) =>
          s.kind !== "faq_category" && s.spaceId ? [s.spaceId] : [],
        ),
      );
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
          spaceId: s.spaceId ?? "",
          collectionId: s.collectionId ?? null,
          categoryId: s.categoryId ?? null,
          apiDefinitionId: s.apiDefinitionId ?? null,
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
      setFaqCategories(categoryList);
      setApiDefinitions(definitionList);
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
  }, [client, faqClient, apiClient, projectId, site.value.siteId]);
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
    list.map((r) => {
      if (r.kind === "api_definition") {
        return {
          kind: "api_definition",
          label: r.label,
          spaceId: null,
          collectionId: null,
          categoryId: null,
          apiDefinitionId: r.apiDefinitionId,
        };
      }
      return faqCategoryKinds.has(r.kind)
        ? {
            kind: "faq_category",
            label: r.label,
            spaceId: null,
            collectionId: null,
            categoryId: r.categoryId,
          }
        : {
            kind: r.kind,
            label: r.label,
            spaceId: r.spaceId,
            collectionId: r.collectionId,
          };
    });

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
            spaceId: s.spaceId ?? "",
            collectionId: s.collectionId ?? null,
            categoryId: s.categoryId ?? null,
            apiDefinitionId: s.apiDefinitionId ?? null,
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
        Space / FAQ 分类 / API 定义默认排除并提示；FAQ 分类与 API
        定义是独立来源， 不进入 Space
        文档池、不复制内容。解析只消费精确已批准修订或精确 API
        修订，不修改源内容、不发布。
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
              disabled={
                busy ||
                (spaces.length === 0 && apiDefinitions.length === 0) ||
                rows.length >= 20
              }
              onClick={() =>
                setRows((list) => [
                  ...list,
                  spaces.length > 0
                    ? {
                        kind: "space",
                        label: spaces[0]?.name ?? "来源",
                        spaceId: spaces[0]?.id ?? "",
                        collectionId: null,
                        categoryId: null,
                        apiDefinitionId: null,
                      }
                    : {
                        kind: "api_definition",
                        label: apiDefinitions[0]?.name ?? "API 定义",
                        spaceId: "",
                        collectionId: null,
                        categoryId: null,
                        apiDefinitionId:
                          apiDefinitions[0]?.apiDefinitionId ?? null,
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
                  尚未配置内容来源。添加知识空间、空间内集合或 FAQ
                  分类后可查看解析预览。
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
                      if (kind === "api_definition") {
                        const chosen =
                          apiDefinitions.find(
                            (d) => d.apiDefinitionId === row.apiDefinitionId,
                          ) ?? apiDefinitions[0];
                        patch(i, {
                          kind,
                          label: chosen?.name ?? row.label,
                          spaceId: "",
                          collectionId: null,
                          categoryId: null,
                          apiDefinitionId: chosen?.apiDefinitionId ?? null,
                        });
                        return;
                      }
                      if (kind === "faq_category") {
                        patch(i, {
                          kind,
                          label:
                            faqCategories.find(
                              (c) => c.categoryId === row.categoryId,
                            )?.name ?? row.label,
                          spaceId: "",
                          collectionId: null,
                          categoryId:
                            row.categoryId ??
                            faqCategories[0]?.categoryId ??
                            null,
                        });
                        return;
                      }
                      patch(i, {
                        kind,
                        spaceId: spaces[0]?.id ?? row.spaceId,
                        collectionId:
                          kind === "space" ? null : row.collectionId,
                        categoryId: null,
                        apiDefinitionId: null,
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
                  {row.kind === "api_definition" ? (
                    <>
                      <label className="sr-only" htmlFor={`source-api-${i}`}>
                        API 定义
                      </label>
                      <select
                        id={`source-api-${i}`}
                        className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                        value={row.apiDefinitionId ?? ""}
                        disabled={busy}
                        onChange={(e) => {
                          const selected = apiDefinitions.find(
                            (d) => d.apiDefinitionId === e.target.value,
                          );
                          patch(i, {
                            apiDefinitionId: e.target.value || null,
                            label: selected?.name ?? row.label,
                          });
                        }}
                      >
                        <option value="">选择 API 定义…</option>
                        {apiDefinitions.map((d) => (
                          <option
                            key={d.apiDefinitionId}
                            value={d.apiDefinitionId}
                          >
                            {d.name}
                            {d.lifecycle === "archived" ? "（已归档）" : ""}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-xs text-slate-400">
                        项目级独立来源；固定最新可发布修订，不替代产品版本。
                      </p>
                    </>
                  ) : row.kind === "faq_category" ? (
                    <>
                      <label
                        className="sr-only"
                        htmlFor={`source-category-${i}`}
                      >
                        FAQ 分类
                      </label>
                      <select
                        id={`source-category-${i}`}
                        className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                        value={row.categoryId ?? ""}
                        disabled={busy}
                        onChange={(e) => {
                          const selected = faqCategories.find(
                            (c) => c.categoryId === e.target.value,
                          );
                          patch(i, {
                            categoryId: e.target.value || null,
                            label: selected?.name ?? row.label,
                          });
                        }}
                      >
                        <option value="">选择 FAQ 分类…</option>
                        {faqCategories.map((c) => (
                          <option key={c.categoryId} value={c.categoryId}>
                            {c.name}
                            {c.lifecycle === "archived" ? "（已归档）" : ""}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-xs text-slate-400">
                        独立 FAQ 分类来源；不写入 Space 来源。
                      </p>
                    </>
                  ) : (
                    <>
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
          API 定义是项目级独立来源：不进入 Space
          文档池、不复制内容；解析固定其最新
          可发布修订，归档或最新修订无效时不会回退到旧修订。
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
        {resolution.faq && (
          <div className="mt-4 rounded-lg border border-slate-200 p-4">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="font-medium text-slate-700">FAQ 草稿解析</span>
              <span className="rounded-lg bg-slate-50 px-3 py-2">
                原始引用 {resolution.faq.rawReferences}
              </span>
              <span className="rounded-lg bg-slate-50 px-3 py-2">
                去重后 {resolution.faq.dedupedCandidates}
              </span>
              <span className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">
                可用 {resolution.faq.visible}
              </span>
              <span className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
                显式回退 {resolution.faq.fallback}
              </span>
              <span className="rounded-lg bg-rose-50 px-3 py-2 text-rose-700">
                隐藏 {resolution.faq.hidden}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              尚无已批准修订 {resolution.faq.hiddenNoApprovedRevision}
              、缺失目标语言
              {resolution.faq.hiddenMissingLocale}、版本不符
              {resolution.faq.excludedVersionMismatch}、归档变体
              {resolution.faq.excludedArchivedVariant}。FAQ 与 Space
              文档池分别计数， 不合并为 Document 候选。
            </p>
            {resolution.faq.archivedCategories.length > 0 && (
              <p
                role="status"
                className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
              >
                已归档 FAQ 分类默认从解析排除：
                {resolution.faq.archivedCategories
                  .map(
                    (id) =>
                      faqCategories.find((c) => c.categoryId === id)?.name ??
                      id,
                  )
                  .join("、")}
              </p>
            )}
          </div>
        )}
        {resolution.apis && (
          <div className="mt-4 rounded-lg border border-slate-200 p-4">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="font-medium text-slate-700">API 草稿解析</span>
              <span className="rounded-lg bg-slate-50 px-3 py-2">
                选中的定义 {resolution.apis.definitions}
              </span>
              <span className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">
                可发布 {resolution.apis.candidates}
              </span>
              <span className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
                固定条目 {resolution.apis.publishedRevisions}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              无可用修订 {resolution.apis.noUsableRevision}（缺少修订
              {resolution.apis.excludedMissingRevision}、最新修订无效
              {resolution.apis.excludedInvalidRevision}）、产品版本不符
              {resolution.apis.excludedVersionMismatch}。 API
              版本不替代产品版本，最新修订无效时不回退旧修订。
            </p>
            {resolution.apis.archivedDefinitions.length > 0 && (
              <p
                role="status"
                className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
              >
                已归档 API 定义默认从解析排除：
                {resolution.apis.archivedDefinitions
                  .map(
                    (id) =>
                      apiDefinitions.find((d) => d.apiDefinitionId === id)
                        ?.name ?? id,
                  )
                  .join("、")}
              </p>
            )}
          </div>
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
